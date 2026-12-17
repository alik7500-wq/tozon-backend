-- Installment schedule type chosen in the deal wizard (step «Рассрочка/График»).
-- ANNUITY = the existing method: equal payments on the remaining balance.
-- HYBRID = reduced share in ordinary months, top-up every N-th month (settings below).
-- INCREASING_BALANCE = annuity schedule; a partial payment re-equalises later months (next migration).
-- Existing contracts get ANNUITY, which is how their schedules were built.
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS installment_type text NOT NULL DEFAULT 'ANNUITY'
  CONSTRAINT deals_installment_type_valid CHECK (installment_type IN ('ANNUITY', 'HYBRID', 'INCREASING_BALANCE'));
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS installment_settings jsonb
  CONSTRAINT deals_installment_settings_valid CHECK (
    installment_settings IS NULL OR (jsonb_typeof(installment_settings) = 'object' AND octet_length(installment_settings::text) <= 2048)
  );
COMMENT ON COLUMN public.deals.installment_type IS 'Installment schedule type: ANNUITY (equal payments), HYBRID, INCREASING_BALANCE.';
COMMENT ON COLUMN public.deals.installment_settings IS 'Parameters of a non-annuity schedule, e.g. HYBRID {regular_share_percent, top_up_every_months}.';
NOTIFY pgrst, 'reload schema';
