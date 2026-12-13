import { maskEmail, maskFullName, maskPhone } from './leadAds.config.js';
import { FormMappingRegistry } from './formMapping.service.js';

/**
 * Smart phone normalizer (M04.2A §7):
 * - Tajikistan 9-digit local (927000101 / 92-700-01-01) -> +992927000101
 * - Explicit +992 / 992 -> +992XXXXXXXXX
 * - Explicit international (+7..., +998..., +1..., 00...) -> +<digits>
 * - Ambiguous foreign number (e.g. 10-digit without + or 992) -> NEVER prepends +992!
 *   Returns status='AMBIGUOUS_FOREIGN' so lead goes to NEEDS_REVIEW.
 */
export function normalizeLeadPhone(rawPhone) {
  const raw = String(rawPhone || '').trim();
  if (!raw) {
    return { e164: null, status: 'MISSING' };
  }

  const hasExplicitPlus = raw.startsWith('+');
  const hasDoubleZero = raw.startsWith('00');
  const digits = raw.replace(/\D/g, '');

  if (digits.length < 7 || digits.length > 15) {
    return { e164: null, status: 'INVALID_LENGTH' };
  }

  // Explicit international prefix (+ or 00)
  if (hasExplicitPlus) {
    return { e164: `+${digits}`, status: 'VALID_INTERNATIONAL' };
  }
  if (hasDoubleZero && digits.length >= 11) {
    return { e164: `+${digits.slice(2)}`, status: 'VALID_INTERNATIONAL' };
  }

  // Tajikistan national 9-digit number (e.g. 92 700 01 01, 90..., 91..., 93..., 98..., 55..., 88..., 00..., 11..., 77..., 20...)
  if (digits.length === 9) {
    return { e164: `+992${digits}`, status: 'VALID_TJ_LOCAL' };
  }

  // Tajikistan 12-digit with 992 prefix without +
  if (digits.length === 12 && digits.startsWith('992')) {
    return { e164: `+${digits}`, status: 'VALID_TJ_INTL' };
  }

  // Ambiguous non-Tajikistan number without explicit '+' (e.g. 10-digit RU/US number)
  // NEVER blindly prepend +992!
  return { e164: null, status: 'AMBIGUOUS_FOREIGN' };
}

function normalizeLanguage(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'ru' || s.includes('рус') || s.includes('russian')) return 'ru';
  if (s === 'tg' || s === 'tj' || s.includes('тоҷ') || s.includes('тадж') || s.includes('tajik')) return 'tg';
  if (s === 'en' || s.includes('eng') || s.includes('англ')) return 'en';
  return null;
}

function normalizeEmail(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

/**
 * Lead Normalizer (M04.2A §7–§8, §15).
 * - Maps RU/TG Instant Form fields via FormMappingRegistry.
 * - NEVER infers gender, nationality, or sensitive attributes from client name.
 * - Marks incomplete / ambiguous contact records as NEEDS_REVIEW (never creates broken client).
 * - Preserves unknown form questions in bounded `extraAnswers` without losing the lead.
 */
export function normalizeMetaLead(rawLead, { formMappingRegistry = new FormMappingRegistry() } = {}) {
  const formId = rawLead?.formId || null;
  const fieldData = Array.isArray(rawLead?.fieldData) ? rawLead.fieldData : [];

  const extracted = {
    firstName: null,
    lastName: null,
    fullName: null,
    phoneRaw: null,
    phoneE164: null,
    phoneStatus: 'MISSING',
    email: null,
    preferredLanguage: null,
    interestedProject: null,
    rooms: null,
    budget: null,
    paymentMethod: null,
    downPayment: null,
    paymentTerm: null,
  };

  const extraAnswers = {};
  const unknownFields = [];

  for (const item of fieldData) {
    const rawKey = String(item?.name || '').trim();
    const rawVal = Array.isArray(item?.values) ? String(item.values[0] ?? '').trim() : String(item?.value ?? '').trim();
    if (!rawKey || !rawVal) continue;

    const { crmFieldName } = formMappingRegistry.resolveCrmField(formId, rawKey);
    if (!crmFieldName) {
      unknownFields.push(rawKey);
      if (Object.keys(extraAnswers).length < 15) {
        extraAnswers[rawKey.slice(0, 64)] = rawVal.slice(0, 200);
      }
      continue;
    }

    switch (crmFieldName) {
      case 'firstName': extracted.firstName = rawVal; break;
      case 'lastName': extracted.lastName = rawVal; break;
      case 'fullName': extracted.fullName = rawVal; break;
      case 'phone': {
        extracted.phoneRaw = rawVal;
        const p = normalizeLeadPhone(rawVal);
        extracted.phoneE164 = p.e164;
        extracted.phoneStatus = p.status;
        break;
      }
      case 'email': extracted.email = normalizeEmail(rawVal); break;
      case 'preferredLanguage': extracted.preferredLanguage = normalizeLanguage(rawVal); break;
      case 'interestedProject': extracted.interestedProject = rawVal.slice(0, 120); break;
      case 'rooms': extracted.rooms = rawVal.slice(0, 40); break;
      case 'budget': extracted.budget = rawVal.slice(0, 80); break;
      case 'paymentMethod': extracted.paymentMethod = rawVal.slice(0, 80); break;
      case 'downPayment': extracted.downPayment = rawVal.slice(0, 60); break;
      case 'paymentTerm': extracted.paymentTerm = rawVal.slice(0, 60); break;
      default:
        extraAnswers[crmFieldName] = rawVal.slice(0, 200);
        break;
    }
  }

  if (!extracted.fullName && (extracted.firstName || extracted.lastName)) {
    extracted.fullName = [extracted.firstName, extracted.lastName].filter(Boolean).join(' ').trim();
  }

  const missingRequiredFields = [];
  const reviewReasons = [];

  const customMapping = formId ? formMappingRegistry.getMapping(formId) : null;
  if (customMapping) {
    for (const f of customMapping.fields) {
      if (!f.required) continue;
      if (f.crmFieldName === 'phone' && !extracted.phoneE164) missingRequiredFields.push('phone');
      else if (f.crmFieldName === 'fullName' && !extracted.fullName) missingRequiredFields.push('fullName');
      else if (f.crmFieldName !== 'phone' && f.crmFieldName !== 'fullName' && !extracted[f.crmFieldName]) {
        missingRequiredFields.push(f.crmFieldName);
      }
    }
  }

  if (!extracted.phoneE164) {
    if (!missingRequiredFields.includes('phone')) missingRequiredFields.push('phone');
    if (extracted.phoneStatus === 'AMBIGUOUS_FOREIGN') {
      reviewReasons.push('AMBIGUOUS_FOREIGN_PHONE');
    } else {
      reviewReasons.push('MISSING_OR_INVALID_PHONE');
    }
  }
  if (!extracted.fullName) {
    reviewReasons.push('MISSING_CLIENT_NAME');
  }

  const status = (missingRequiredFields.length > 0 || reviewReasons.length > 0)
    ? 'NEEDS_REVIEW'
    : 'READY';

  const maskedPreview = [
    extracted.fullName ? maskFullName(extracted.fullName) : null,
    extracted.phoneE164 ? maskPhone(extracted.phoneE164) : (extracted.phoneRaw ? maskPhone(extracted.phoneRaw) : null),
    extracted.email ? maskEmail(extracted.email) : null,
  ].filter(Boolean).join(' · ') || null;

  return {
    status,
    reviewReasons,
    missingRequiredFields,
    mappingVersion: customMapping?.mappingVersion || 'default-v1',
    contact: {
      firstName: extracted.firstName,
      lastName: extracted.lastName,
      fullName: extracted.fullName,
      phoneE164: extracted.phoneE164,
      phoneStatus: extracted.phoneStatus,
      email: extracted.email,
      preferredLanguage: extracted.preferredLanguage,
    },
    intent: {
      interestedProject: extracted.interestedProject,
      rooms: extracted.rooms,
      budget: extracted.budget,
      paymentMethod: extracted.paymentMethod,
      downPayment: extracted.downPayment,
      paymentTerm: extracted.paymentTerm,
      extraAnswers,
    },
    unknownFields,
    maskedPreview,
  };
}
