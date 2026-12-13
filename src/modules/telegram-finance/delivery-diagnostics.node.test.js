// Run without installing dependencies or touching Telegram/Supabase:
//   node --test --experimental-test-module-mocks src/modules/telegram-finance/delivery-diagnostics.node.test.js
// Everything external is a stub: fetch, the repository, the clock and the logger.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// bot.js pulls these in for interactive chat handling; the daily report never uses them.
mock.module('../passport-bridge/service.js', { namedExports: { passportBridge: { handle: async () => false, cleanup: async () => {} } } });
mock.module('../buyer-portal/instance.js', { namedExports: { buyerBot: { handle: async () => false } } });
// Delegates to the real renderer unless a test asks it to fail.
const realReport = await import('./report.js');
let renderOverride = null;
mock.module('./report.js', { namedExports: { ...realReport, renderReport: (...args) => (renderOverride ? renderOverride(...args) : realReport.renderReport(...args)) } });

const { FinanceBot, TelegramAPI } = await import('./bot.js');
const { telegramReason } = await import('./delivery-diagnostics.js');

const TOKEN = 'SECRET_TOKEN_123:ABCDEF';
const CHAT = '987654321';
const DATE = '2026-12-13';
const DESK = 'Касса Тестовая';
const owner = { telegram_id: CHAT, status: 'APPROVED', slot: 'AKMALKHON', cash_desk_id: null };
const snapshot = { desks: [{ id: 'a', name: DESK }], payments: [{ id: 1, currency: 'USD', amount_minor: 123456, payment_date: DATE, settlement_method: 'CASH', status: 'ACTIVE', cash_desk_id: 'a', payer_name: 'Клиент Тестов' }], expenses: [], deals: [] };

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const html = status => ({ ok: false, status, json: async () => { throw new SyntaxError('Unexpected token <'); } });
const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
const networkError = code => Object.assign(new TypeError(`fetch failed https://api.telegram.org/bot${TOKEN}/sendMessage`), { cause: { code } });

// A stateful repository stub: deliveries persist across bot instances (like the database).
function makeRepo(store = new Map()) {
  const calls = { finish: [] };
  const repo = {
    store, calls,
    find: async () => owner,
    subscribers: async () => [owner],
    snapshot: async () => snapshot,
    claimLease: async () => true,
    deliveries: async date => [...store.values()].filter(d => d.report_date === date),
    beginDelivery: async (id, date) => { const key = `${id}:${date}`; if (store.has(key)) return null; const row = { telegram_id: id, report_date: date, status: 'PROCESSING' }; store.set(key, row); return row; },
    finishDelivery: async (id, date, status) => { calls.finish.push(status); if (repo.failSent && status === 'SENT') throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); store.get(`${id}:${date}`).status = status; },
  };
  return repo;
}
function makeBot(fetchImpl, { repo = makeRepo(), at = '2026-12-13T17:00:04Z' } = {}) {
  let now = new Date(at);
  const warnings = [];
  const fetchCalls = [];
  const api = new TelegramAPI(TOKEN, async (url, init) => { fetchCalls.push({ url, init }); return fetchImpl(fetchCalls.length); });
  const bot = new FinanceBot(repo, api, { clock: () => now, logger: { warn: (...args) => warnings.push(args.join(' ')) }, passport: { handle: async () => false, cleanup: async () => {} }, sync: async () => {} });
  return { bot, repo, warnings, fetchCalls, advance: ms => { now = new Date(now.getTime() + ms); } };
}
const diagnostic = warnings => {
  assert.equal(warnings.length, 1, 'exactly one review warning');
  const [prefix, payload] = warnings[0].split(/ (?=\{)/);
  assert.equal(prefix, 'Telegram finance delivery requires review');
  return JSON.parse(payload);
};
// Nothing secret, identifying or report-related may appear in the log line.
function assertRedacted(warnings) {
  const text = warnings.join('\n');
  for (const secret of [TOKEN, 'SECRET_TOKEN', CHAT, DESK, 'Клиент', '1 234,56', 'api.telegram.org', 'blocked by the user', 'Forbidden', 'Too Many Requests']) {
    assert.ok(!text.includes(secret), `log must not contain ${secret}`);
  }
}
// After an UNKNOWN: same minute, a later minute and a restarted process must not resend.
async function assertNoResend(ctx) {
  const sent = ctx.fetchCalls.length;
  await ctx.bot.daily();
  ctx.advance(60_000); await ctx.bot.daily();
  ctx.advance(3_600_000); await ctx.bot.daily();
  const restarted = makeBot(() => json(200, { ok: true, result: {} }), { repo: ctx.repo, at: '2026-12-13T17:30:00Z' });
  await restarted.bot.daily();
  assert.equal(ctx.fetchCalls.length, sent, 'no resend by the same process');
  assert.equal(restarted.fetchCalls.length, 0, 'no resend after restart');
  assert.equal(ctx.repo.store.get(`${CHAT}:${DATE}`).status, 'UNKNOWN');
}

test('a successful delivery is SENT and logs nothing', async () => {
  const ctx = makeBot(() => json(200, { ok: true, result: { message_id: 1 } }));
  await ctx.bot.daily();
  assert.deepEqual(ctx.repo.calls.finish, ['SENT']);
  assert.deepEqual(ctx.warnings, []);
});

test('client timeout is classified as TIMEOUT, may have been delivered, and is not resent', async () => {
  const ctx = makeBot(() => { throw timeoutError(); });
  await ctx.bot.daily();
  const d = diagnostic(ctx.warnings);
  assert.equal(d.phase, 'SEND'); assert.equal(d.kind, 'TIMEOUT'); assert.equal(d.possibly_delivered, true);
  assert.equal(d.http_status, null); assert.equal(d.telegram_code, null);
  assert.deepEqual(ctx.repo.calls.finish, ['UNKNOWN']);
  assertRedacted(ctx.warnings);
  await assertNoResend(ctx);
});

test('connect timeout from undici is still a TIMEOUT', async () => {
  const ctx = makeBot(() => { throw networkError('UND_ERR_CONNECT_TIMEOUT'); });
  await ctx.bot.daily();
  const d = diagnostic(ctx.warnings);
  assert.equal(d.kind, 'TIMEOUT'); assert.equal(d.cause, 'UND_ERR_CONNECT_TIMEOUT');
  assertRedacted(ctx.warnings);
  await assertNoResend(ctx);
});

test('network error keeps only the system error code', async () => {
  for (const code of ['ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN']) {
    const ctx = makeBot(() => { throw networkError(code); });
    await ctx.bot.daily();
    const d = diagnostic(ctx.warnings);
    assert.equal(d.kind, 'NETWORK'); assert.equal(d.cause, code); assert.equal(d.possibly_delivered, true);
    assertRedacted(ctx.warnings);
    await assertNoResend(ctx);
  }
});

test('Telegram error responses keep the HTTP and Telegram codes and a fixed reason key', async () => {
  const cases = [
    [403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 'BOT_BLOCKED'],
    [400, { ok: false, error_code: 400, description: `Bad Request: chat not found ${CHAT}` }, 'CHAT_NOT_FOUND'],
    [401, { ok: false, error_code: 401, description: 'Unauthorized' }, 'UNAUTHORIZED'],
    [429, { ok: false, error_code: 429, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } }, 'RATE_LIMITED'],
    [502, { ok: false, error_code: 502, description: 'Bad Gateway' }, 'TELEGRAM_SERVER_ERROR'],
    [400, { ok: false, error_code: 400, description: `Bad Request: something new about ${CHAT}` }, 'OTHER'],
  ];
  for (const [status, body, reason] of cases) {
    const ctx = makeBot(() => json(status, body));
    await ctx.bot.daily();
    const d = diagnostic(ctx.warnings);
    assert.equal(d.kind, 'TELEGRAM_ERROR'); assert.equal(d.http_status, status); assert.equal(d.telegram_code, body.error_code);
    assert.equal(d.reason, reason); assert.equal(d.possibly_delivered, false);
    assert.equal(d.retry_after, body.parameters?.retry_after ?? null);
    assertRedacted(ctx.warnings);
    await assertNoResend(ctx);
  }
});

test('a non-JSON answer (proxy or Telegram outage page) is BAD_RESPONSE', async () => {
  const ctx = makeBot(() => html(502));
  await ctx.bot.daily();
  const d = diagnostic(ctx.warnings);
  assert.equal(d.kind, 'BAD_RESPONSE'); assert.equal(d.http_status, 502); assert.equal(d.possibly_delivered, true);
  assertRedacted(ctx.warnings);
  await assertNoResend(ctx);
});

test('failure on a later part of a long report says earlier parts were delivered', async () => {
  const longSnapshot = { ...snapshot, payments: Array.from({ length: 400 }, (_, i) => ({ ...snapshot.payments[0], id: i + 1 })) };
  const repo = makeRepo(); repo.snapshot = async () => longSnapshot;
  // Only "Расходы подробно" style views are long; force a long text through the renderer stub.
  renderOverride = () => 'x'.repeat(9000);
  try {
    const ctx = makeBot(n => (n === 1 ? json(200, { ok: true, result: {} }) : json(400, { ok: false, error_code: 400, description: 'Bad Request: message is too long' })), { repo });
    await ctx.bot.daily();
    const d = diagnostic(ctx.warnings);
    assert.equal(d.part, 2); assert.ok(d.parts >= 2); assert.equal(d.reason, 'MESSAGE_TOO_LONG'); assert.equal(d.possibly_delivered, true);
    assertRedacted(ctx.warnings);
    await assertNoResend(ctx);
  } finally { renderOverride = null; }
});

test('a rendering failure is reported as INTERNAL/RENDER without any Telegram call', async () => {
  renderOverride = () => { throw new TypeError(`Cannot read amount for ${DESK} of ${CHAT}`); };
  try {
    const ctx = makeBot(() => json(200, { ok: true, result: {} }));
    await ctx.bot.daily();
    const d = diagnostic(ctx.warnings);
    assert.equal(d.phase, 'RENDER'); assert.equal(d.kind, 'INTERNAL'); assert.equal(d.error_name, 'TypeError'); assert.equal(d.possibly_delivered, false);
    assert.equal(ctx.fetchCalls.length, 0);
    assertRedacted(ctx.warnings);
    await assertNoResend(ctx);
  } finally { renderOverride = null; }
});

test('a failed SENT write after Telegram accepted is RECORD and possibly delivered', async () => {
  const repo = makeRepo(); repo.failSent = true;
  const ctx = makeBot(() => json(200, { ok: true, result: {} }), { repo });
  await ctx.bot.daily();
  const d = diagnostic(ctx.warnings);
  assert.equal(d.phase, 'RECORD'); assert.equal(d.kind, 'INTERNAL'); assert.equal(d.db_code, '57014'); assert.equal(d.possibly_delivered, true);
  assert.deepEqual(repo.calls.finish, ['SENT', 'UNKNOWN']);
  assertRedacted(ctx.warnings);
  repo.failSent = false;
  await assertNoResend(ctx);
});

test('thrown Telegram errors keep the old code/retryAfter contract and never carry the token', async () => {
  const api429 = new TelegramAPI(TOKEN, async () => json(429, { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 9 } }));
  const e1 = await api429.call('sendMessage', { chat_id: CHAT, text: 'secret report' }).catch(e => e);
  assert.equal(e1.message, 'TELEGRAM_REQUEST_FAILED'); assert.equal(e1.code, 429); assert.equal(e1.retryAfter, 9);
  const apiNet = new TelegramAPI(TOKEN, async () => { throw networkError('ECONNRESET'); });
  const e2 = await apiNet.call('getMe').catch(e => e);
  assert.equal(e2.code, 'NETWORK');
  for (const e of [e1, e2]) {
    const dump = JSON.stringify({ ...e, message: e.message, stack: e.stack });
    assert.ok(!dump.includes('SECRET_TOKEN') && !dump.includes(CHAT) && !dump.includes('secret report'));
    assert.equal(e.cause, undefined, 'the original fetch error is not chained');
  }
});

test('the request still has a client timeout', async () => {
  const ctx = makeBot(() => json(200, { ok: true, result: {} }));
  await ctx.bot.daily();
  assert.ok(ctx.fetchCalls[0].init.signal instanceof AbortSignal);
  assert.equal(telegramReason(undefined), null);
});
