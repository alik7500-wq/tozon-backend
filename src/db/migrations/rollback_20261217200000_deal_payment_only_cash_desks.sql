DELETE FROM public.user_cash_desk_access WHERE deal_payments_only;
ALTER TABLE public.user_cash_desk_access DROP COLUMN IF EXISTS deal_payments_only;
