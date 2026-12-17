-- ПКО из сделки для менеджеров: касса, открытая только для приёма оплаты по своей сделке.
-- Такая касса не даёт просмотра кассы, меню ПКО, правки, аннулирования и удаления.
ALTER TABLE public.user_cash_desk_access
  ADD COLUMN IF NOT EXISTS deal_payments_only boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.user_cash_desk_access.deal_payments_only IS
  'true: касса доступна менеджеру только для ПКО из своей сделки (POST /api/deals/:id/payments)';
