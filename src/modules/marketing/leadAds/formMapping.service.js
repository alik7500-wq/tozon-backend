/**
 * M04.2A Form Mapping Configuration (§8).
 * Supports per-form versioned mappings (Meta Field Name -> CRM Field Name)
 * with built-in RU/TG Instant Form aliases so changing form questions never drops a lead.
 */
export const DEFAULT_FIELD_ALIASES = Object.freeze({
  fullName: ['full_name', 'fullname', 'фио', 'ф.и.о.', 'ному_насаб', 'ном_ва_насаб', 'имя_и_фамилия'],
  firstName: ['first_name', 'firstname', 'имя', 'ном'],
  lastName: ['last_name', 'lastname', 'фамилия', 'насаб'],
  phone: ['phone_number', 'phone', 'телефон', 'номер_телефона', 'рақами_телефон', 'телефони_тамос', 'mobile'],
  email: ['email', 'e_mail', 'почта', 'электронная_почта', 'почтаи_электронӣ'],
  preferredLanguage: ['preferred_language', 'language', 'язык', 'забон', 'забони_муошират'],
  interestedProject: ['interested_project', 'project', 'жилой_комплекс', 'жк', 'маҷмааи_истиқоматӣ'],
  rooms: ['rooms', 'room_count', 'количество_комнат', 'комнат', 'шумораи_ҳуҷра', 'ҳуҷра'],
  budget: ['budget', 'price_range', 'бюджет', 'бюджет_покупателя', 'буҷа', 'маблағ', 'нарх'],
  paymentMethod: ['payment_method', 'payment_type', 'способ_оплаты', 'форма_оплаты', 'тарзи_пардохт', 'усули_пардохт'],
  downPayment: ['down_payment', 'initial_payment', 'первоначальный_взнос', 'пв', 'пешпардохт'],
  paymentTerm: ['payment_term', 'installment_term', 'срок_рассрочки', 'срок_оплаты', 'муҳлат', 'муҳлати_пардохти_қисм_ба_қисм'],
});

export class FormMappingRegistry {
  constructor(initialMappings = []) {
    this._byFormId = new Map();
    for (const m of initialMappings) {
      this.registerMapping(m);
    }
  }

  registerMapping({
    formId,
    projectId,
    mappingVersion = '1.0.0',
    fields = [],
  }) {
    if (!formId || !projectId) {
      throw new Error('Form mapping requires formId and projectId');
    }
    this._byFormId.set(String(formId), Object.freeze({
      formId: String(formId),
      projectId: Number(projectId),
      mappingVersion: String(mappingVersion),
      fields: fields.map(f => Object.freeze({
        metaFieldName: String(f.metaFieldName).trim().toLowerCase(),
        crmFieldName: String(f.crmFieldName).trim(),
        dataType: String(f.dataType || 'string'),
        required: Boolean(f.required),
        normalizationRule: String(f.normalizationRule || 'trim'),
      })),
    }));
  }

  getMapping(formId) {
    return this._byFormId.get(String(formId)) || null;
  }

  /**
   * Resolves a Meta Instant Form field name to a canonical CRM field name.
   */
  resolveCrmField(formId, rawMetaFieldName) {
    const normalizedKey = String(rawMetaFieldName || '').trim().toLowerCase().replace(/\s+/g, '_');
    const custom = this.getMapping(formId);
    if (custom) {
      const hit = custom.fields.find(f => f.metaFieldName === normalizedKey);
      if (hit) return { crmFieldName: hit.crmFieldName, rule: hit, fromCustomMapping: true };
    }
    for (const [crmFieldName, aliases] of Object.entries(DEFAULT_FIELD_ALIASES)) {
      if (aliases.includes(normalizedKey)) {
        return { crmFieldName, rule: null, fromCustomMapping: false };
      }
    }
    return { crmFieldName: null, rule: null, fromCustomMapping: false };
  }
}
