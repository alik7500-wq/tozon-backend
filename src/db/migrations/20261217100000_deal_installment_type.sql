-- Installment schedule type chosen in the deal wizard (step «Рассрочка/График»).
-- ANNUITY = the existing method: equal payments on the remaining balance.
-- HYBRID and INCREASING_BALANCE are reserved; their calculation is not configured yet.
-- Existing contracts get ANNUITY, which is how their schedules were built.
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS installment_type text NOT NULL DEFAULT 'ANNUITY'
  CONSTRAINT deals_installment_type_valid CHECK (installment_type IN ('ANNUITY', 'HYBRID', 'INCREASING_BALANCE'));
COMMENT ON COLUMN public.deals.installment_type IS 'Installment schedule type: ANNUITY (equal payments), HYBRID, INCREASING_BALANCE.';
NOTIFY pgrst, 'reload schema';
