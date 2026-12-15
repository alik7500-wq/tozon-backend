import { MarketingApiError } from '../errors/marketingErrors.js';

/**
 * M04.4C-C4.4.1 — Safe, idempotent, fail-closed binding resolver for Controlled Lead Recovery.
 *
 * Rules:
 * 1. NEVER deletes, deactivates, or overwrites an existing active binding.
 * 2. Reuses an existing active binding ONLY when ALL parameters match exactly:
 *    - channel_type ('META_LEAD_ADS')
 *    - organization_id
 *    - project_id
 *    - meta_page_id
 *    - meta_form_id
 *    - is_active === true
 * 3. Fails closed on ANY mismatch (organization, project, page, form, or ambiguity).
 * 4. Creates a new binding via queueRepo.upsertChannelBinding ONLY when no exact active binding exists.
 */
export async function resolveOrCreateRecoveryBinding({
  queueRepo,
  organizationId = 1,
  projectId,
  channelType = 'META_LEAD_ADS',
  metaPageId,
  metaAdAccountId = 'act_1487124836940471',
  metaFormId,
  slaFirstContactMinutes = 15,
}) {
  if (!queueRepo) {
    throw new MarketingApiError('queueRepo обязателен для resolveOrCreateRecoveryBinding', {
      code: 'MARKETING_RECOVERY_INVALID_ARGS',
      statusCode: 500,
    });
  }
  const expectedOrgId = Number(organizationId);
  const expectedProjectId = Number(projectId);
  const expectedPageId = String(metaPageId || '').trim();
  const expectedFormId = String(metaFormId || '').trim();

  if (!Number.isInteger(expectedOrgId) || expectedOrgId <= 0) {
    throw new MarketingApiError('Некорректный organizationId для Recovery', {
      code: 'MARKETING_RECOVERY_INVALID_ORG',
      statusCode: 400,
    });
  }
  if (!Number.isInteger(expectedProjectId) || expectedProjectId <= 0) {
    throw new MarketingApiError('Некорректный projectId для Recovery', {
      code: 'MARKETING_RECOVERY_INVALID_PROJECT',
      statusCode: 400,
    });
  }
  if (!expectedPageId || !expectedFormId) {
    throw new MarketingApiError('Для Controlled Recovery обязательны metaPageId и metaFormId', {
      code: 'MARKETING_RECOVERY_INVALID_CHANNEL',
      statusCode: 400,
    });
  }

  const resolved = await queueRepo.resolveActiveBinding({
    channelType,
    metaPageId: expectedPageId,
    metaFormId: expectedFormId,
  });

  if (resolved.status === 'AMBIGUOUS') {
    throw new MarketingApiError(
      `Неоднозначная активная привязка для Page=${expectedPageId}, Form=${expectedFormId} (fail-closed).`,
      { code: 'MARKETING_RECOVERY_BINDING_AMBIGUOUS', statusCode: 409 },
    );
  }

  if (resolved.status === 'MATCHED' && resolved.binding) {
    const b = resolved.binding;
    const isExactFormBinding = b.meta_form_id !== null && String(b.meta_form_id) === expectedFormId;

    // Organization & project ownership must ALWAYS match (both exact-form and page-wide bindings)
    if (Number(b.organization_id) !== expectedOrgId) {
      throw new MarketingApiError(
        `Отказ Recovery (fail-closed): активная привязка принадлежит другой организации (expected=${expectedOrgId}, actual=${b.organization_id}).`,
        { code: 'MARKETING_RECOVERY_BINDING_ORG_MISMATCH', statusCode: 403 },
      );
    }
    if (Number(b.project_id) !== expectedProjectId) {
      throw new MarketingApiError(
        `Отказ Recovery (fail-closed): активная привязка принадлежит другому проекту (expected=${expectedProjectId}, actual=${b.project_id}).`,
        { code: 'MARKETING_RECOVERY_BINDING_PROJECT_MISMATCH', statusCode: 409 },
      );
    }
    if (String(b.meta_page_id) !== expectedPageId || b.is_active !== true) {
      throw new MarketingApiError(
        'Отказ Recovery (fail-closed): параметры активной привязки не совпадают с целевой страницей.',
        { code: 'MARKETING_RECOVERY_BINDING_MISMATCH', statusCode: 409 },
      );
    }

    if (isExactFormBinding) {
      return {
        action: 'REUSED_EXISTING_BINDING',
        binding: b,
      };
    }
  }

  // No exact (page_id + form_id) active binding exists yet -> create cleanly
  const created = await queueRepo.upsertChannelBinding({
    projectId: expectedProjectId,
    channelType,
    metaPageId: expectedPageId,
    metaAdAccountId,
    metaFormId: expectedFormId,
    slaFirstContactMinutes,
  });

  return {
    action: 'CREATED_NEW_BINDING',
    binding: created,
  };
}
