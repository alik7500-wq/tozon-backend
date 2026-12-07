// Bare nine-digit numbers follow the existing Tajik local-number convention.
export function normalizeNotificationPhone(raw) {
  const value = String(raw ?? '').trim().replace(/[\s().-]/g, '');
  if (!/^\+?\d+$/.test(value)) return null;
  let digits = value.replace(/^\+/, '');
  if (value.startsWith('00')) digits = digits.slice(2);
  else if (/^8992\d{9}$/.test(value)) digits = digits.slice(1);
  else if (/^0?\d{9}$/.test(value)) digits = '992' + digits.slice(-9);
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  if (digits.startsWith('992') && digits.length !== 12) return null;
  return '+' + digits;
}
export function notificationChannels(raw) {
  const phone = normalizeNotificationPhone(raw);
  return { phone, payom: Boolean(phone && phone.startsWith('+992')), messenger: Boolean(phone) };
}
export function messengerLinks(raw, text) {
  const phone = normalizeNotificationPhone(raw);
  if (!phone || !String(text ?? '').trim()) return null;
  return {
    whatsapp: 'https://wa.me/' + phone.slice(1) + '?text=' + encodeURIComponent(text),
    telegram: 'https://t.me/' + phone + '?text=' + encodeURIComponent(text)
  };
}
