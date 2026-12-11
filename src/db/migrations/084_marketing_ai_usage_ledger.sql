-- M03.1 Draft Migration: Persistent AI Usage & Cost Control Ledger
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_ai_usage_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  user_id BIGINT NOT NULL,
  project_id BIGINT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  is_mock BOOLEAN NOT NULL DEFAULT TRUE,
  request_hash TEXT NOT NULL,
  business_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RESERVED', 'COMPLETED', 'RELEASED', 'UNCERTAIN', 'REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID', 'PROVIDER_ERROR', 'TIMEOUT_UNCERTAIN')),
  reserved_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  actual_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  provider_request_id TEXT,
  latency_ms INTEGER,
  generation_outcome TEXT,
  validation_outcome TEXT,
  rejection_reason TEXT,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_mkt_ai_usage_ledger_date_status
  ON public.mkt_ai_usage_ledger (business_date, status);

CREATE INDEX IF NOT EXISTS idx_mkt_ai_usage_ledger_hash
  ON public.mkt_ai_usage_ledger (request_hash);

ALTER TABLE public.mkt_ai_usage_ledger ENABLE ROW LEVEL SECURITY;
