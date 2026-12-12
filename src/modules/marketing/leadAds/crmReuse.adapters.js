/**
 * M04.1 CRM Reuse Adapters & Business Deduplication Contract (§9–§10).
 *
 * Prepares clean interfaces for M04.3 integration with existing TOZON CRM services:
 * - crm_intake_lead / crm_intake_matches (lead-intake/intake.service.js)
 * - ContactsService.resolveOrCreateActiveContactResult (contacts/contacts.service.js)
 * - RoundRobinService (leads/roundRobin.service.js -> fn_select_and_assign_lead_atomic)
 * - leadSla.service.js (09:00–18:00 Asia/Dushanbe, 15-min SLA)
 * - user_project_access (migration 066 fail-closed project scoping)
 *
 * IMPORTANT: On M04.1 these adapters operate strictly in dry-run / contract mode.
 * They DO NOT create real CRM leads, DO NOT modify sales funnel rules, and DO NOT
 * touch reports/marketingAttribution.service.js or Instagram Direct.
 */

/**
 * Normalizes a Tajikistan / international phone number to canonical E.164 format (+992XXXXXXXXX)
 * for M04.3 Level-2 business deduplication.
 */
export function normalizePhoneE164(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 9) return `+992${digits}`;
  if (digits.length === 12 && digits.startsWith('992')) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

/**
 * Business-level deduplication decision contract (M04.1 §10 — pure function, ready for M04.3).
 *
 * Rules:
 * - NEVER merges two different people solely by matching full_name.
 * - NEVER merges leads across different projects (projectId isolation).
 * - Preserves immutable repeat touchpoint history.
 */
export function evaluateBusinessDeduplication({
  projectId,
  normalizedPhone,
  existingContactsByPhone = [],
  existingActiveLeadsForProject = [],
}) {
  if (!normalizedPhone) {
    return { action: 'CREATE_NEW_LEAD', reason: 'NO_VALID_PHONE', contactId: null, existingLeadId: null };
  }

  const activeContacts = existingContactsByPhone.filter(c => !c.archived);
  if (activeContacts.length > 1) {
    return {
      action: 'HOLD_AMBIGUOUS_CONTACT',
      reason: 'MULTIPLE_ACTIVE_CONTACTS_FOR_PHONE',
      candidateContactIds: activeContacts.map(c => c.id),
      contactId: null,
      existingLeadId: null,
    };
  }

  const contact = activeContacts[0] || null;
  if (!contact) {
    return { action: 'CREATE_CONTACT_AND_LEAD', reason: 'NEW_PHONE', contactId: null, existingLeadId: null };
  }

  const sameProjectLead = existingActiveLeadsForProject.find(
    l => Number(l.project_id) === Number(projectId) && !['SIGNED', 'LOST'].includes(String(l.stage || l.status || '').toUpperCase()),
  );

  if (sameProjectLead) {
    return {
      action: 'APPEND_REPEAT_TOUCHPOINT',
      reason: 'ACTIVE_LEAD_EXISTS_FOR_PROJECT',
      contactId: contact.id,
      existingLeadId: sameProjectLead.id,
      preserveFirstTouch: true,
    };
  }

  return {
    action: 'CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT',
    reason: 'CROSS_PROJECT_OR_NEW_CYCLE',
    contactId: contact.id,
    existingLeadId: null,
    preserveFirstTouch: true,
  };
}

/**
 * Dry-run CRM intake adapter for M04.1 (never creates real CRM leads).
 */
export function createDryRunCrmIntakeAdapter() {
  const recordedDryRuns = [];
  return {
    mode: 'DRY_RUN_M04_1',
    targets: Object.freeze([
      'crm_intake_lead',
      'crm_intake_matches',
      'ContactsService.resolveOrCreateActiveContactResult',
      'RoundRobinService.getEligibleReps',
      'leadSla.service.js',
      'user_project_access',
    ]),
    recordedDryRuns,
    async dryRunOrIntake(payload) {
      recordedDryRuns.push({ ...payload, recordedAt: new Date().toISOString() });
      return { crmLeadId: null, contactId: null, dryRun: true };
    },
  };
}

/**
 * Isolated Sandbox CRM Intake Adapter for M04.2A §14 testing.
 * Exercises crm_intake_matches, ContactsService.resolveOrCreateActiveContactResult,
 * and crm_intake_lead contracts WITHOUT creating real CRM leads in Production.
 */
export function createSandboxCrmIntakeAdapter({
  findMatchesByPhone,
  resolveActiveContact,
  createLeadRecord,
} = {}) {
  return {
    mode: 'SANDBOX_ISOLATED_ADAPTER',
    async evaluateAndSimulateIntake({ projectId, normalizedLead }) {
      if (!normalizedLead || normalizedLead.status === 'NEEDS_REVIEW' || !normalizedLead.contact?.phoneE164) {
        return {
          action: 'NEEDS_REVIEW',
          reason: normalizedLead?.reviewReasons?.[0] || 'MISSING_OR_INVALID_PHONE',
          crmLeadId: null,
          contactId: null,
          createdRealLead: false,
        };
      }

      const phone = normalizedLead.contact.phoneE164;
      const matches = typeof findMatchesByPhone === 'function'
        ? await findMatchesByPhone(phone)
        : [];
      const contactRes = typeof resolveActiveContact === 'function'
        ? await resolveActiveContact({ phone, fullName: normalizedLead.contact.fullName })
        : { status: 'NEW', contacts: [] };

      const existingContacts = contactRes.status === 'AMBIGUOUS'
        ? (contactRes.candidateIds || []).map(id => ({ id, archived: false }))
        : (contactRes.contact ? [{ id: contactRes.contact.id, archived: false }] : []);

      const decision = evaluateBusinessDeduplication({
        projectId,
        normalizedPhone: phone,
        existingContactsByPhone: existingContacts,
        existingActiveLeadsForProject: matches,
      });

      if (decision.action === 'HOLD_AMBIGUOUS_CONTACT') {
        return { ...decision, crmLeadId: null, contactId: null, createdRealLead: false };
      }
      if (decision.action === 'APPEND_REPEAT_TOUCHPOINT') {
        return { ...decision, crmLeadId: decision.existingLeadId, createdRealLead: false };
      }

      if (typeof createLeadRecord === 'function') {
        const sim = await createLeadRecord({
          projectId,
          contactId: decision.contactId,
          phoneE164: phone,
          fullName: normalizedLead.contact.fullName,
        });
        return {
          ...decision,
          crmLeadId: sim?.leadId ?? null,
          contactId: sim?.contactId ?? decision.contactId,
          createdRealLead: false,
        };
      }

      return { ...decision, crmLeadId: null, createdRealLead: false };
    },
  };
}
