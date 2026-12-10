export function isPayomDeliveryUnknown(code) {
  return ['PAYOM_TIMEOUT', 'PAYOM_NETWORK_ERROR', 'PAYOM_HTTP_408'].includes(code)
    || /^PAYOM_HTTP_5[0-9]{2}$/.test(code);
}

export const PAYOM_DELIVERY_UNKNOWN_MESSAGE =
  'Статус доставки неизвестен. Проверьте попытку в Payom перед повторной отправкой.';
