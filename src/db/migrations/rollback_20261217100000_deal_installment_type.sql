-- Rolls back 20261217120000_change_installment_type, 20261217110000_increasing_balance_rebalance
-- and 20261217100000_deal_installment_type.
DROP FUNCTION IF EXISTS public.change_installment_type_atomic(bigint, bigint, jsonb);
DROP TRIGGER IF EXISTS zz_increasing_balance_rebalance ON public.payments;
DROP FUNCTION IF EXISTS tozon_internal.rebalance_increasing_balance_on_payment();
DROP FUNCTION IF EXISTS public.rebalance_increasing_balance_schedule(bigint, date);
ALTER TABLE public.deals DROP COLUMN IF EXISTS installment_settings;
ALTER TABLE public.deals DROP COLUMN IF EXISTS installment_type;
NOTIFY pgrst, 'reload schema';
