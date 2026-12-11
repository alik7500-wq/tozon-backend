import { randomUUID } from 'node:crypto';

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days bounded retention (M03.7 §10)

const SECRET_AND_PII_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /EAA[A-Za-z0-9]{20,}/g,
  /\+?\d[\d\s\-()]{8,15}\d/g,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  /\b[A-Z]{2}\d{6,8}\b/g,
];

function sanitizeValue(node) {
  if (typeof node === 'string') {
    let out = node;
    for (const rx of SECRET_AND_PII_PATTERNS) {
      out = out.replace(rx, '[REDACTED]');
    }
    return out;
  }
  if (Array.isArray(node)) return node.map(sanitizeValue);
  if (node && typeof node === 'object') {
    const cleaned = {};
    for (const [k, v] of Object.entries(node)) {
      if (/(api_?key|token|secret|authorization|password|passport|phone)/i.test(k)) {
        cleaned[k] = '[REDACTED]';
      } else {
        cleaned[k] = sanitizeValue(v);
      }
    }
    return cleaned;
  }
  return node;
}

/**
 * Safe, sanitized, TTL-bounded local diagnostic store for rejected AI responses (M03.7 §10).
 * Enables zero-cost offline replay of rejected responses without re-calling OpenAI
 * and without double-counting financial usage.
 */
export class RejectedDiagnosticsStore {
  constructor({ ttlMs = DEFAULT_TTL_MS, maxEntries = 100 } = {}) {
    this._ttlMs = ttlMs;
    this._maxEntries = maxEntries;
    this._entries = new Map();
  }

  _prune(nowMs = Date.now()) {
    for (const [id, rec] of this._entries.entries()) {
      if (new Date(rec.expiresAt).getTime() <= nowMs) {
        this._entries.delete(id);
      }
    }
    while (this._entries.size > this._maxEntries) {
      const oldestKey = this._entries.keys().next().value;
      this._entries.delete(oldestKey);
    }
  }

  save({
    requestId = null,
    model = null,
    promptVersion = null,
    validatorVersion = null,
    errorCode = null,
    jsonPath = null,
    matchedSnippet = null,
    selectedFactIds = [],
    selectedTariffIds = [],
    usage = null,
    rejectionReason = null,
    rawStrategy = null,
    now = new Date(),
  }) {
    this._prune(now.getTime());
    const id = randomUUID();
    const record = {
      id,
      requestId,
      model,
      promptVersion,
      validatorVersion,
      errorCode,
      jsonPath,
      matchedSnippet: matchedSnippet ? sanitizeValue(String(matchedSnippet).slice(0, 200)) : null,
      selectedFactIds: [...(selectedFactIds || [])],
      selectedTariffIds: [...(selectedTariffIds || [])],
      usage: usage ? {
        promptTokens: Number(usage.promptTokens || 0),
        completionTokens: Number(usage.completionTokens || 0),
        cachedTokens: Number(usage.cachedTokens || 0),
        estimatedCostUsd: Number(usage.estimatedCostUsd || 0),
        latencyMs: usage.latencyMs ?? null,
      } : null,
      rejectionReason: rejectionReason ? sanitizeValue(String(rejectionReason)) : null,
      sanitizedRawStrategy: rawStrategy ? sanitizeValue(rawStrategy) : null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this._ttlMs).toISOString(),
    };
    this._entries.set(id, record);
    return record;
  }

  getById(id, now = new Date()) {
    this._prune(now.getTime());
    return this._entries.get(String(id)) || null;
  }

  list(now = new Date()) {
    this._prune(now.getTime());
    return [...this._entries.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
