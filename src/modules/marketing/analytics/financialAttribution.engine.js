import { ATTRIBUTION_MODELS } from './financialMetrics.constants.js';

/**
 * M05.1 — Sales Attribution Engine (First Touch & Last Touch with Zero Double-Counting).
 *
 * Chain: Ad Account -> Campaign -> Ad Set -> Ad -> Lead -> Client -> Deal -> Contract -> Payment.
 *
 * Guarantees:
 * 1. Every contract and every payment is attributed to AT MOST ONE source bucket per model.
 * 2. Sum of attributed values across all campaigns + ORGANIC + DIRECT + UNKNOWN === exact total.
 * 3. Supports multiple leads per client, repeat inquiries, and multiple contracts per client.
 * 4. Supports manual source overrides with immutable audit trail (latest override wins).
 */

function normalizeSourceBucket(tp) {
  if (!tp) {
    return {
      channel: 'UNKNOWN',
      adAccountId: null,
      campaignId: null,
      adsetId: null,
      adId: null,
      formId: null,
      leadId: null,
    };
  }
  const src = String(tp.sourceCode || 'UNKNOWN').toUpperCase();
  const isPaidMeta = src === 'META_LEAD_ADS' || src === 'FACEBOOK_LEAD_ADS' || src === 'INSTAGRAM_LEAD_ADS';
  return {
    channel: isPaidMeta ? 'META_PAID' : (src === 'ORGANIC' || src === 'DIRECT' ? src : 'UNKNOWN'),
    adAccountId: tp.adAccountId || null,
    campaignId: tp.campaignId || null,
    adsetId: tp.adsetId || null,
    adId: tp.adId || null,
    formId: tp.formId || null,
    leadId: tp.leadId || null,
  };
}

/**
 * Resolves single winning attribution for a deal/contract under FIRST_TOUCH or LAST_TOUCH.
 * Manual overrides (ordered chronologically) take precedence while preserving audit trail.
 */
export function resolveEntityAttribution({
  clientId,
  dealId,
  contractId = null,
  contractSignedAt = null,
  leads = [],
  sourceOverrides = [],
  model = ATTRIBUTION_MODELS.FIRST_TOUCH,
}) {
  // 1. Check immutable manual overrides for this contract or deal (latest wins)
  const relevantOverrides = sourceOverrides
    .filter(o =>
      (contractId && o.entityType === 'CONTRACT' && String(o.entityId) === String(contractId))
      || (dealId && o.entityType === 'DEAL' && String(o.entityId) === String(dealId)),
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  if (relevantOverrides.length > 0) {
    const latest = relevantOverrides[relevantOverrides.length - 1];
    return {
      model,
      overridden: true,
      overrideAuditCount: relevantOverrides.length,
      overrideReason: latest.reason,
      overrideActorUserId: latest.actorUserId,
      ...normalizeSourceBucket({
        sourceCode: latest.newSourceCode,
        adAccountId: latest.newAdAccountId || null,
        campaignId: latest.newCampaignId || null,
        adsetId: latest.newAdsetId || null,
        adId: latest.newAdId || null,
      }),
    };
  }

  // 2. Collect all eligible leads for this client (created on or before contract signing if known)
  const cutoffMs = contractSignedAt ? Date.parse(contractSignedAt) : Number.POSITIVE_INFINITY;
  const clientLeads = leads
    .filter(l => String(l.clientId) === String(clientId))
    .filter(l => !l.createdAt || Date.parse(l.createdAt) <= cutoffMs)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  if (clientLeads.length === 0) {
    return {
      model,
      overridden: false,
      overrideAuditCount: 0,
      ...normalizeSourceBucket(null),
    };
  }

  const chosen = model === ATTRIBUTION_MODELS.LAST_TOUCH
    ? clientLeads[clientLeads.length - 1]
    : clientLeads[0];

  return {
    model,
    overridden: false,
    overrideAuditCount: 0,
    ...normalizeSourceBucket(chosen),
  };
}
