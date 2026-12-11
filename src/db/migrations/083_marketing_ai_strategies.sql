-- M03 Draft Migration: Persistent storage for TOZON AI Targeting Strategies
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_ai_strategies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'GENERATED', 'REVIEW_REQUIRED', 'APPROVED', 'REJECTED', 'ARCHIVED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  is_mock_ai BOOLEAN NOT NULL DEFAULT TRUE,
  ai_provider TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_params_json JSONB NOT NULL,
  commercial_snapshot_json JSONB NOT NULL,
  policy_report_json JSONB NOT NULL,
  strategy_json JSONB NOT NULL,
  token_usage_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  manager_notes TEXT NOT NULL DEFAULT '',
  created_by_user_id BIGINT NOT NULL,
  approved_by_user_id BIGINT,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_ai_strategies_org_project_created
  ON public.mkt_ai_strategies (organization_id, project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_ai_strategies_status
  ON public.mkt_ai_strategies (status);

ALTER TABLE public.mkt_ai_strategies ENABLE ROW LEVEL SECURITY;
