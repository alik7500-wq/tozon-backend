import { getServiceDB, getDB } from '../../db/connection.js';
import { AppError } from '../../shared/errors/errorHandler.js';

function getSafeDB() {
  try {
    return getServiceDB();
  } catch {
    return getDB();
  }
}

export function assertContactMergeRole(user) {
  if (!user || !['ADMIN', 'DIRECTOR'].includes(user.role)) {
    throw new AppError('Недостаточно прав для работы с дублями контактов', 403, 'FORBIDDEN');
  }
}

export function getProjectScope(user) {
  const allProjects = user?.all_projects_access === true;
  const allowedProjectIds = new Set(
    Array.isArray(user?.allowed_project_ids) ? user.allowed_project_ids.map(String) : []
  );
  return { allProjects, allowedProjectIds };
}

function isLeadVisibleToScope(lead, scope) {
  if (scope.allProjects) return true;
  if (lead.interested_project_id === null || lead.interested_project_id === undefined) return false;
  return scope.allowedProjectIds.has(String(lead.interested_project_id));
}

function isContactVisibleToScope(contactLeads, scope) {
  if (scope.allProjects) return true;
  if (scope.allowedProjectIds.size === 0) return false;
  // Unlinked contacts have no proven project scope: never expose to restricted users
  if (!contactLeads || contactLeads.length === 0) return false;
  return contactLeads.every((l) => isLeadVisibleToScope(l, scope));
}

function hasOutOfScopeLeads(contactLeads, scope) {
  if (scope.allProjects) return false;
  return (contactLeads || []).some((l) => !isLeadVisibleToScope(l, scope));
}

function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildChannels(contact) {
  const channels = [];
  if (contact.phone) {
    channels.push({ type: 'PHONE', value: contact.phone });
  }
  if (contact.secondary_phone) {
    channels.push({ type: 'SECONDARY_PHONE', value: contact.secondary_phone });
  }
  if (contact.external_contact_id) {
    channels.push({
      type: 'INSTAGRAM',
      account_id: contact.instagram_account_id || null,
      external_contact_id: contact.external_contact_id
    });
  }
  return channels;
}

export function createContactsService({ dbProvider = getSafeDB, rpcCaller = null } = {}) {
  async function loadContactWithRelations(db, contactId) {
    const { data: contact, error } = await db
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .maybeSingle();

    if (error) throw new AppError('Ошибка загрузки контакта', 500);
    if (!contact) throw new AppError('Контакт не найден', 404, 'CONTACT_NOT_FOUND');

    const { data: leads, error: leadsErr } = await db
      .from('leads')
      .select('id, full_name, status, stage, responsible_user_id, interested_project_id, projects!interested_project_id(name), deals(id, status, contract_number)')
      .eq('contact_id', contactId);

    if (leadsErr) throw new AppError('Ошибка загрузки связанных лидов', 500);

    const { count: commCount, error: commErr } = await db
      .from('lead_communications')
      .select('id', { count: 'exact', head: true })
      .eq('contact_id', contactId);

    if (commErr) throw new AppError('Ошибка загрузки коммуникаций контакта', 500);

    return {
      contact,
      leads: leads || [],
      communicationsCount: Number(commCount || 0)
    };
  }

  return {
    async listContacts(user, { search = '', limit = 50 } = {}) {
      assertContactMergeRole(user);
      const scope = getProjectScope(user);
      if (!scope.allProjects && scope.allowedProjectIds.size === 0) {
        return [];
      }

      const db = dbProvider();
      let query = db
        .from('contacts')
        .select('*')
        .eq('status', 'ACTIVE')
        .order('id', { ascending: false })
        .limit(Math.min(Math.max(Number(limit) || 50, 1), 200));

      const term = String(search || '').trim();
      if (term) {
        const escaped = term.replace(/[%_,]/g, '');
        if (/^\d+$/.test(escaped)) {
          query = query.or(`id.eq.${escaped},full_name.ilike.%${escaped}%,phone.ilike.%${escaped}%`);
        } else {
          query = query.or(`full_name.ilike.%${escaped}%,phone.ilike.%${escaped}%`);
        }
      }

      const { data: contacts, error } = await query;
      if (error) throw new AppError('Ошибка поиска контактов', 500);
      if (!contacts || contacts.length === 0) return [];

      const ids = contacts.map((c) => c.id);
      const { data: leads, error: leadsErr } = await db
        .from('leads')
        .select('id, contact_id, interested_project_id, stage, status')
        .in('contact_id', ids);

      if (leadsErr) throw new AppError('Ошибка проверки связей контактов', 500);

      const leadsByContact = new Map();
      for (const l of leads || []) {
        const key = Number(l.contact_id);
        if (!leadsByContact.has(key)) leadsByContact.set(key, []);
        leadsByContact.get(key).push(l);
      }

      return contacts
        .filter((c) => isContactVisibleToScope(leadsByContact.get(Number(c.id)) || [], scope))
        .map((c) => {
          const visibleLeads = (leadsByContact.get(Number(c.id)) || []).filter((l) => isLeadVisibleToScope(l, scope));
          return {
            ...c,
            leads_count: visibleLeads.length,
            channels: buildChannels(c)
          };
        });
    },

    async findDuplicates(user, contactId) {
      assertContactMergeRole(user);
      const scope = getProjectScope(user);
      const db = dbProvider();
      const { contact: target, leads: targetLeads } = await loadContactWithRelations(db, Number(contactId));

      if (!isContactVisibleToScope(targetLeads, scope)) {
        throw new AppError('Нет доступа к проекту контакта', 403, 'FORBIDDEN');
      }

      const { data: candidates, error } = await db
        .from('contacts')
        .select('*')
        .eq('status', 'ACTIVE')
        .neq('id', target.id)
        .limit(300);

      if (error) throw new AppError('Ошибка поиска дублей контактов', 500);

      const candidateIds = (candidates || []).map((c) => c.id);
      const leadsByContact = new Map();
      if (candidateIds.length > 0) {
        const { data: allLeads, error: allLeadsErr } = await db
          .from('leads')
          .select('id, contact_id, interested_project_id, stage, status, projects!interested_project_id(name)')
          .in('contact_id', candidateIds);

        if (allLeadsErr) throw new AppError('Ошибка проверки связей кандидатов', 500);

        for (const l of allLeads || []) {
          const key = Number(l.contact_id);
          if (!leadsByContact.has(key)) leadsByContact.set(key, []);
          leadsByContact.get(key).push(l);
        }
      }

      const targetNormName = normalizeName(target.full_name);
      const matches = [];

      for (const c of candidates || []) {
        const cLeads = leadsByContact.get(Number(c.id)) || [];
        if (!isContactVisibleToScope(cLeads, scope)) continue;

        const reasons = [];
        let hintOnly = true;
        let confidence = 'LOW';

        if (target.normalized_phone && c.normalized_phone && target.normalized_phone === c.normalized_phone) {
          reasons.push('EXACT_PHONE');
          hintOnly = false;
          confidence = 'HIGH';
        }
        if (
          (target.normalized_phone && c.secondary_phone && c.secondary_phone.replace(/\D/g, '').endsWith(target.normalized_phone.slice(-9))) ||
          (c.normalized_phone && target.secondary_phone && target.secondary_phone.replace(/\D/g, '').endsWith(c.normalized_phone.slice(-9)))
        ) {
          reasons.push('SECONDARY_PHONE');
          hintOnly = false;
          if (confidence === 'LOW') confidence = 'MEDIUM';
        }
        if (
          target.instagram_account_id &&
          target.external_contact_id &&
          target.instagram_account_id === c.instagram_account_id &&
          target.external_contact_id === c.external_contact_id
        ) {
          reasons.push('SAME_INSTAGRAM');
          hintOnly = false;
          confidence = 'HIGH';
        }
        if (targetNormName && targetNormName !== 'контакт' && normalizeName(c.full_name) === targetNormName) {
          reasons.push('SIMILAR_NAME');
        }

        if (reasons.length === 0) continue;

        const visibleLeads = cLeads.filter((l) => isLeadVisibleToScope(l, scope));
        matches.push({
          contact: c,
          reasons,
          hint_only: hintOnly,
          confidence,
          warning: hintOnly ? 'Совпадение имени — только подсказка, проверьте телефон/канал перед объединением' : null,
          leads_count: visibleLeads.length,
          projects: [...new Set(visibleLeads.map((l) => l.projects?.name).filter(Boolean))],
          channels: buildChannels(c)
        });
      }

      const order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
      matches.sort((a, b) => order[a.confidence] - order[b.confidence]);

      return {
        target_contact: {
          ...target,
          channels: buildChannels(target),
          leads_count: targetLeads.filter((l) => isLeadVisibleToScope(l, scope)).length
        },
        candidates: matches
      };
    },

    async previewMerge(user, { primary_contact_id, source_contact_id }) {
      assertContactMergeRole(user);
      const primaryId = Number(primary_contact_id);
      const sourceId = Number(source_contact_id);
      if (!primaryId || !sourceId || primaryId === sourceId) {
        throw new AppError('Укажите два разных контакта для предпросмотра', 400, 'INVALID_CONTACTS');
      }

      const scope = getProjectScope(user);
      const db = dbProvider();
      const [primaryData, sourceData] = await Promise.all([
        loadContactWithRelations(db, primaryId),
        loadContactWithRelations(db, sourceId)
      ]);

      const { contact: primary, leads: primaryLeads } = primaryData;
      const { contact: source, leads: sourceLeads, communicationsCount: sourceCommsCount } = sourceData;

      if (primary.status !== 'ACTIVE' || source.status !== 'ACTIVE') {
        throw new AppError('Один из контактов уже объединён', 409, 'CONTACT_ALREADY_MERGED');
      }

      if (
        !isContactVisibleToScope(primaryLeads, scope) ||
        !isContactVisibleToScope(sourceLeads, scope) ||
        hasOutOfScopeLeads(primaryLeads, scope) ||
        hasOutOfScopeLeads(sourceLeads, scope)
      ) {
        throw new AppError('Недостаточно проектных прав для объединения этих контактов', 403, 'FORBIDDEN');
      }

      const matchingFields = [];
      const conflictingFields = [];

      if (normalizeName(primary.full_name) === normalizeName(source.full_name)) {
        matchingFields.push({ field: 'full_name', value: primary.full_name });
      } else {
        conflictingFields.push({
          field: 'full_name',
          primary_value: primary.full_name,
          source_value: source.full_name,
          resolution: 'KEEP_PRIMARY'
        });
      }

      if (primary.normalized_phone && source.normalized_phone) {
        if (primary.normalized_phone === source.normalized_phone) {
          matchingFields.push({ field: 'phone', value: primary.phone });
        } else {
          conflictingFields.push({
            field: 'phone',
            primary_value: primary.phone,
            source_value: source.phone,
            resolution: primary.secondary_phone ? 'KEEP_PRIMARY' : 'STORE_SOURCE_AS_SECONDARY'
          });
        }
      }

      const primaryHasIg = Boolean(primary.instagram_account_id && primary.external_contact_id);
      const sourceHasIg = Boolean(source.instagram_account_id && source.external_contact_id);
      if (primaryHasIg && sourceHasIg) {
        if (
          primary.instagram_account_id === source.instagram_account_id &&
          primary.external_contact_id === source.external_contact_id
        ) {
          matchingFields.push({ field: 'instagram_identity', value: primary.external_contact_id });
        } else {
          conflictingFields.push({
            field: 'instagram_identity',
            primary_value: `${primary.instagram_account_id}:${primary.external_contact_id}`,
            source_value: `${source.instagram_account_id}:${source.external_contact_id}`,
            resolution: 'KEEP_PRIMARY_AND_PRESERVE_ALIAS'
          });
        }
      }

      const mapLead = (l, role) => ({
        id: l.id,
        contact_role: role,
        project_id: l.interested_project_id,
        project_name: l.projects?.name || null,
        status: l.status,
        stage: l.stage,
        responsible_user_id: l.responsible_user_id,
        has_signed_deal: Array.isArray(l.deals) && l.deals.some((d) => d.status === 'SIGNED')
      });

      const linkedLeads = [
        ...primaryLeads.map((l) => mapLead(l, 'PRIMARY')),
        ...sourceLeads.map((l) => mapLead(l, 'SOURCE_TO_RELINK'))
      ];

      const changes = [];
      if (!primary.phone && source.phone) {
        changes.push(`Скопировать телефон ${source.phone} в основной контакт`);
      }
      if (!primaryHasIg && sourceHasIg) {
        changes.push(`Привязать Instagram ${source.external_contact_id} к основному контакту`);
      }
      if (primaryHasIg && sourceHasIg && conflictingFields.some((f) => f.field === 'instagram_identity')) {
        changes.push('Конфликт Instagram: идентичность основного контакта сохраняется без перезаписи, исходная сохраняется в alias');
      }
      changes.push(`Перепривязать лидов: ${sourceLeads.length} (этапы, ответственные, проекты и SLA сохраняются)`);
      changes.push(`Перепривязать коммуникаций: ${sourceCommsCount}`);
      changes.push(`Сохранить контакт #${source.id} со статусом MERGED (alias -> #${primary.id}) без удаления истории`);
      changes.push('Договоры (SIGNED), покупатели, платежи, история назначений и операции Instagram не изменяются');

      const { data: previewHash, error: hashErr } = await db.rpc('fn_compute_contact_merge_preview_hash', {
        p_primary_contact_id: primaryId,
        p_source_contact_id: sourceId
      });
      if (hashErr) {
        throw new AppError('Ошибка вычисления контрольной суммы предпросмотра', 500);
      }

      return {
        primary_contact: { ...primary, channels: buildChannels(primary) },
        source_contact: { ...source, channels: buildChannels(source) },
        expected_primary_version: primary.version,
        expected_source_version: source.version,
        preview_hash: previewHash || null,
        matching_fields: matchingFields,
        conflicting_fields: conflictingFields,
        linked_leads: linkedLeads,
        linked_channels: {
          primary: buildChannels(primary),
          source: buildChannels(source)
        },
        changes
      };
    },

    async executeMerge(user, payload) {
      assertContactMergeRole(user);
      const {
        primary_contact_id,
        source_contact_id,
        expected_primary_version,
        expected_source_version,
        expected_preview_hash,
        idempotency_key,
        confirm
      } = payload || {};

      if (confirm !== true) {
        throw new AppError('Требуется явное подтверждение после предпросмотра', 400, 'CONFIRMATION_REQUIRED');
      }
      if (!idempotency_key || !String(idempotency_key).trim()) {
        throw new AppError('Требуется ключ идемпотентности', 400, 'IDEMPOTENCY_KEY_REQUIRED');
      }
      if (!expected_preview_hash || !String(expected_preview_hash).trim()) {
        throw new AppError('Требуется корректный expected_preview_hash из предпросмотра', 400, 'PREVIEW_HASH_REQUIRED');
      }

      const primaryId = Number(primary_contact_id);
      const sourceId = Number(source_contact_id);
      if (!primaryId || !sourceId || primaryId === sourceId) {
        throw new AppError('Укажите два разных контакта', 400, 'INVALID_CONTACTS');
      }

      const scope = getProjectScope(user);
      const db = dbProvider();
      const [primaryData, sourceData] = await Promise.all([
        loadContactWithRelations(db, primaryId),
        loadContactWithRelations(db, sourceId)
      ]);

      if (
        !isContactVisibleToScope(primaryData.leads, scope) ||
        !isContactVisibleToScope(sourceData.leads, scope) ||
        hasOutOfScopeLeads(primaryData.leads, scope) ||
        hasOutOfScopeLeads(sourceData.leads, scope)
      ) {
        throw new AppError('Недостаточно проектных прав для объединения этих контактов', 403, 'FORBIDDEN');
      }

      const rpcParams = {
        p_primary_contact_id: primaryId,
        p_source_contact_id: sourceId,
        p_actor_user_id: Number(user.id),
        p_expected_primary_version: Number(expected_primary_version),
        p_expected_source_version: Number(expected_source_version),
        p_idempotency_key: String(idempotency_key).trim(),
        p_confirm: true,
        p_expected_preview_hash: String(expected_preview_hash).trim()
      };

      let result;
      if (rpcCaller) {
        result = await rpcCaller(rpcParams);
      } else {
        const { data, error } = await db.rpc('fn_merge_contacts_atomic', rpcParams);
        if (error) {
          throw new AppError('Ошибка выполнения объединения контактов', 500);
        }
        result = data;
      }

      if (!result?.success) {
        const code = result?.error_code || 'MERGE_FAILED';
        const status =
          code === 'CONTACT_NOT_FOUND' ? 404 :
          code === 'FORBIDDEN' ? 403 :
          ['STALE_PREVIEW', 'CONTACT_ALREADY_MERGED', 'IDEMPOTENCY_CONFLICT', 'ORGANIZATION_MISMATCH'].includes(code) ? 409 : 400;
        throw new AppError(result?.message || 'Не удалось объединить контакты', status, code);
      }

      return result;
    },

    async resolveActiveContact({ organization_id = 1, normalized_phone = null, instagram_account_id = null, external_contact_id = null } = {}) {
      const db = dbProvider();
      const { data, error } = await db.rpc('fn_resolve_active_contact', {
        p_organization_id: Number(organization_id),
        p_normalized_phone: normalized_phone,
        p_instagram_account_id: instagram_account_id,
        p_external_contact_id: external_contact_id
      });
      if (error) {
        throw new AppError('Ошибка разрешения активного контакта', 500);
      }
      return data && data.id ? data : null;
    },

    async resolveOrCreateActiveContactResult({
      organization_id = 1,
      full_name = 'Контакт',
      phone = null,
      normalized_phone = null,
      instagram_account_id = null,
      external_contact_id = null,
      source_code = null
    } = {}) {
      const db = dbProvider();
      const normPhone = normalized_phone || (phone ? String(phone).replace(/\D/g, '') || null : null);
      if (!normPhone && !(instagram_account_id && external_contact_id)) {
        return { status: 'NOT_FOUND', contact: null };
      }
      const { data, error } = await db.rpc('fn_resolve_or_create_active_contact_result', {
        p_organization_id: Number(organization_id),
        p_full_name: full_name || 'Контакт',
        p_phone: phone || null,
        p_normalized_phone: normPhone,
        p_instagram_account_id: instagram_account_id || null,
        p_external_contact_id: external_contact_id || null,
        p_source_code: source_code || null
      });
      if (error) {
        throw new AppError('Ошибка разрешения или создания активного контакта', 500);
      }
      return data || { status: 'NOT_FOUND', contact: null };
    },

    async resolveOrCreateActiveContact(params = {}) {
      const res = await this.resolveOrCreateActiveContactResult(params);
      if (res.status === 'AMBIGUOUS') {
        throw new AppError(
          'Найдено несколько активных контактов с этим телефоном; требуется объединение',
          409,
          'CONTACT_AMBIGUOUS'
        );
      }
      return res.contact && res.contact.id ? res.contact : null;
    }
  };
}

export const ContactsService = createContactsService();
