ALTER TABLE public.deals DROP COLUMN IF EXISTS installment_settings;
ALTER TABLE public.deals DROP COLUMN IF EXISTS installment_type;
NOTIFY pgrst, 'reload schema';
