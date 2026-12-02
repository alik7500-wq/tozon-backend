/**
 * Utility for normalizing and validating phone numbers for SMS transmission.
 * Target standard for Tajikistan: +992XXXXXXXXX (12 characters total).
 */

export function normalizePhoneNumber(rawPhone) {
  if (!rawPhone || typeof rawPhone !== 'string') {
    return {
      isValid: false,
      normalized: null,
      error: 'Телефонный номер не указан или имеет неверный тип'
    };
  }

  // Trim whitespace
  const trimmed = rawPhone.trim();
  
  // Remove spaces, hyphens, parentheses, dots
  let cleaned = trimmed.replace(/[\s\-\(\)\.]/g, '');

  if (/^\+?\d+$/.test(cleaned)) {
    if (cleaned.startsWith('00')) cleaned = '+' + cleaned.slice(2);
    else if (/^8992\d{9}$/.test(cleaned)) cleaned = '+' + cleaned.slice(1);
    else if (/^0?\d{9}$/.test(cleaned)) cleaned = '+992' + cleaned.slice(-9);
    else if (!cleaned.startsWith('+')) cleaned = '+' + cleaned;
  }

  // Specific validation for Tajikistan numbers: +992 followed by 9 digits
  const tajikRegex = /^\+992[0-9]{9}$/;
  // General international validation as fallback (E.164 standard)
  const internationalRegex = /^\+[1-9][0-9]{7,14}$/;

  if (tajikRegex.test(cleaned)) {
    return {
      isValid: true,
      normalized: cleaned,
      country: 'TJ',
      error: null
    };
  } else if (internationalRegex.test(cleaned) && !cleaned.startsWith('+992')) {
    return {
      isValid: true,
      normalized: cleaned,
      country: 'INTL',
      error: null
    };
  }

  return {
    isValid: false,
    normalized: null,
    error: `Недопустимый формат телефонного номера: ${rawPhone}`
  };
}
