// Safe, structured diagnostics for Telegram finance deliveries.
// Never include the bot token, Telegram chat/user IDs, the request URL,
// Telegram's raw error description or any part of the report text.

const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,40}$/;
const SAFE_NAME = /^[A-Za-z]{1,40}$/;
const SAFE_DB_CODE = /^[A-Z0-9]{5}$|^PGRST\d{3}$/;
const TIMEOUT_CAUSES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

// Telegram descriptions are mapped to fixed keys; the description itself is never kept.
const REASONS = [
  [/bot was blocked by the user/i, 'BOT_BLOCKED'],
  [/chat not found/i, 'CHAT_NOT_FOUND'],
  [/user is deactivated/i, 'USER_DEACTIVATED'],
  [/can't initiate conversation/i, 'CANNOT_INITIATE'],
  [/message is too long/i, 'MESSAGE_TOO_LONG'],
  [/message text is empty/i, 'EMPTY_TEXT'],
  [/can't parse entities/i, 'PARSE_ERROR'],
  [/reply markup|BUTTON_DATA_INVALID|inline keyboard/i, 'BAD_MARKUP'],
  [/too many requests/i, 'RATE_LIMITED'],
  [/unauthorized/i, 'UNAUTHORIZED'],
  [/internal server error|bad gateway|gateway timeout|service unavailable/i, 'TELEGRAM_SERVER_ERROR'],
];

export function telegramReason(description) {
  if (typeof description !== 'string' || !description) return null;
  for (const [pattern, key] of REASONS) if (pattern.test(description)) return key;
  return 'OTHER';
}

function safeCause(error) {
  const code = error?.cause?.code ?? error?.cause?.cause?.code;
  return typeof code === 'string' && SAFE_CODE.test(code) ? code : null;
}

export function isTimeout(error) {
  return ['TimeoutError', 'AbortError'].includes(error?.name) || TIMEOUT_CAUSES.has(safeCause(error));
}

const safeInt = value => (Number.isSafeInteger(Number(value)) && value !== null && value !== '' ? Number(value) : null);

// Builds the error thrown by TelegramAPI.call. `code` and `retryAfter` keep their
// previous meaning (Telegram/HTTP code, or 'NETWORK') for existing callers.
export function telegramFailure({ kind, httpStatus = null, telegramCode = null, reason = null, retryAfter = null, cause = null }) {
  const error = new Error('TELEGRAM_REQUEST_FAILED');
  error.kind = kind;
  error.httpStatus = safeInt(httpStatus);
  error.telegramCode = safeInt(telegramCode);
  error.reason = reason;
  error.causeCode = cause;
  error.retryAfter = safeInt(retryAfter) ?? undefined;
  error.code = kind === 'TELEGRAM_ERROR' ? (error.telegramCode ?? error.httpStatus) : 'NETWORK';
  return error;
}

export function fetchFailure(error) {
  return telegramFailure({ kind: isTimeout(error) ? 'TIMEOUT' : 'NETWORK', cause: safeCause(error) });
}

// Whether Telegram may have shown the recipient (part of) the report.
function possiblyDelivered(kind, part) {
  if (part > 1) return true; // earlier parts were accepted
  return kind === 'TIMEOUT' || kind === 'NETWORK' || kind === 'BAD_RESPONSE';
}

export function describeDeliveryFailure(error, { phase, reportDate, elapsedMs }) {
  const base = { phase, report_date: reportDate, elapsed_ms: Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : null };
  if (phase === 'SEND' && error?.message === 'TELEGRAM_REQUEST_FAILED') {
    const part = safeInt(error.part) ?? 1;
    return {
      ...base,
      kind: error.kind || 'UNCLASSIFIED',
      http_status: error.httpStatus ?? null,
      telegram_code: error.telegramCode ?? null,
      reason: error.reason ?? null,
      cause: error.causeCode ?? null,
      retry_after: error.retryAfter ?? null,
      part,
      parts: safeInt(error.parts),
      possibly_delivered: phase === 'SEND' && possiblyDelivered(error.kind, part),
    };
  }
  // Rendering, local exceptions or a failed SENT write: report only the error class/DB code.
  return {
    ...base,
    kind: 'INTERNAL',
    error_name: typeof error?.name === 'string' && SAFE_NAME.test(error.name) ? error.name : null,
    db_code: typeof error?.code === 'string' && SAFE_DB_CODE.test(error.code) ? error.code : null,
    possibly_delivered: phase === 'RECORD',
  };
}
