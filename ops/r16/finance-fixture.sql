-- Extend the disposable R16 schema for two projects and the 14 finance cases.
ALTER TABLE public.projects ADD COLUMN name text, ADD COLUMN developer_name text, ADD COLUMN address text, ADD COLUMN currency text;
INSERT INTO public.projects(id,amount,name,currency) VALUES (7,0,'Fixture A','USD'),(8,0,'Fixture B','USD');
ALTER TABLE public.buildings ADD COLUMN project_id integer REFERENCES public.projects(id), ADD COLUMN sort_order integer;
INSERT INTO public.buildings(id,name,project_id,sort_order) VALUES (70,'Building A',7,1),(80,'Building B',8,1);
ALTER TABLE public.sections ADD COLUMN building_id integer REFERENCES public.buildings(id), ADD COLUMN name text, ADD COLUMN code text;
INSERT INTO public.sections(id,building_id,name) VALUES (70,70,'A'),(80,80,'B');
ALTER TABLE public.floors ADD COLUMN section_id integer REFERENCES public.sections(id), ADD COLUMN floor_number integer, ADD COLUMN name text;
INSERT INTO public.floors(id,section_id,floor_number,name) VALUES (70,70,1,'A'),(80,80,1,'B');
ALTER TABLE public.layout_types ADD COLUMN name text, ADD COLUMN code text, ADD COLUMN image_path text,
  ADD COLUMN technical_plan_path text, ADD COLUMN furnished_plan_path text;
ALTER TABLE public.units ADD COLUMN floor_id integer REFERENCES public.floors(id),
  ADD COLUMN layout_type_id integer REFERENCES public.layout_types(id), ADD COLUMN unit_number text, ADD COLUMN unit_kind text,
  ADD COLUMN rooms integer, ADD COLUMN area_m2_x100 integer, ADD COLUMN price_per_m2_minor integer,
  ADD COLUMN manual_total_price_minor integer, ADD COLUMN status text, ADD COLUMN archived_at timestamptz;
INSERT INTO public.units(id,amount,floor_id,unit_number,unit_kind,area_m2_x100,status)
  VALUES (70,0,70,'A-1','APARTMENT',5000,'SOLD'),(80,0,80,'B-1','APARTMENT',5000,'SOLD');
ALTER TABLE public.leads ADD COLUMN full_name text, ADD COLUMN phone text, ADD COLUMN secondary_phone text,
  ADD COLUMN inn text, ADD COLUMN passport_series text, ADD COLUMN passport_number text, ADD COLUMN passport_issued_by text,
  ADD COLUMN passport_issue_date date, ADD COLUMN birth_date date, ADD COLUMN registration_address text;
INSERT INTO public.leads(id,amount,full_name) VALUES (70,0,'Buyer A'),(80,0,'Buyer B');
ALTER TABLE public.deals ADD COLUMN lead_id integer REFERENCES public.leads(id), ADD COLUMN unit_id integer REFERENCES public.units(id),
  ADD COLUMN responsible_user_id integer REFERENCES public.users(id), ADD COLUMN currency text, ADD COLUMN status text,
  ADD COLUMN payment_type text, ADD COLUMN contract_number text, ADD COLUMN deal_date date, ADD COLUMN created_at timestamptz,
  ADD COLUMN signed_at timestamptz, ADD COLUMN base_price_minor integer, ADD COLUMN discount_minor integer,
  ADD COLUMN final_price_minor integer, ADD COLUMN down_payment_minor integer;
-- Same employee owns both records to distinguish project scope from manager ownership.
INSERT INTO public.deals(id,amount,lead_id,unit_id,responsible_user_id,currency,status,payment_type,contract_number,final_price_minor,down_payment_minor,created_at)
  VALUES (70,0,70,70,1,'USD','SIGNED','INSTALLMENT','A-70',30000,0,now()),
         (80,0,80,80,1,'USD','SIGNED','INSTALLMENT','B-80',60000,0,now()),
         (81,0,80,80,2,'USD','SIGNED','INSTALLMENT','B-81',90000,0,now());
ALTER TABLE public.deal_payment_schedules ADD COLUMN deal_id integer REFERENCES public.deals(id),
  ADD COLUMN payment_number integer, ADD COLUMN due_date date, ADD COLUMN amount_minor integer,
  ADD COLUMN paid_amount_minor integer, ADD COLUMN status text;
INSERT INTO public.deal_payment_schedules(id,amount,deal_id,payment_number,due_date,amount_minor,paid_amount_minor,status)
  VALUES (70,0,70,1,current_date-7,30000,0,'OVERDUE'),(80,0,80,1,current_date-8,60000,0,'OVERDUE');
ALTER TABLE public.dictionaries ALTER COLUMN id TYPE uuid USING NULL::uuid,
  ADD COLUMN type text, ADD COLUMN code text, ADD COLUMN name text, ADD COLUMN is_active boolean, ADD COLUMN sort_order integer;
INSERT INTO public.dictionaries(id,type,code,name,is_active,sort_order) VALUES
  ('00000000-0000-4000-8000-000000000010','CASH_DESK','SALES_MANAGER_Dadojon','Касса менеджера (Дадочон)',true,1),
  ('00000000-0000-4000-8000-000000000020','CASH_DESK','SALES_MANAGER','Касса продаж (Акмалхон)',true,2),
  ('00000000-0000-4000-8000-000000000030','CASH_DESK','MAIN_CASHIER','Главная касса (Илхомчон)',true,3);
UPDATE public.users SET permissions=permissions || ARRAY['finance.payment_calendar'] WHERE id IN (1,2);
INSERT INTO public.users(id,amount,name,email,role,permissions,is_active)
  VALUES (3,0,'Fixture cashier','cashier@example.invalid','SALES_MANAGER',ARRAY[]::text[],true);
CREATE TABLE public.user_cash_desk_access (
  user_id integer REFERENCES public.users(id), cash_desk_id uuid REFERENCES public.dictionaries(id),
  can_view boolean, can_create_income boolean, can_create_expense boolean, can_edit boolean, can_void boolean, can_delete boolean
);
GRANT SELECT ON public.user_cash_desk_access TO service_role;
INSERT INTO public.user_cash_desk_access VALUES
  (1,'00000000-0000-4000-8000-000000000010',true,false,false,false,false,false),
  (3,'00000000-0000-4000-8000-000000000010',true,true,true,false,false,false),
  (3,'00000000-0000-4000-8000-000000000020',false,true,false,false,false,false),
  (3,'00000000-0000-4000-8000-000000000030',false,true,false,false,false,false);
ALTER TABLE public.payments ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START 1000), ALTER COLUMN amount SET DEFAULT 0,
  ADD COLUMN deal_id integer REFERENCES public.deals(id), ADD COLUMN created_by_user_id integer REFERENCES public.users(id),
  ADD COLUMN cash_desk_id uuid REFERENCES public.dictionaries(id), ADD COLUMN amount_minor integer DEFAULT 0,
  ADD COLUMN amount_usd numeric, ADD COLUMN amount_tjs numeric, ADD COLUMN exchange_rate numeric,
  ADD COLUMN currency text DEFAULT 'USD', ADD COLUMN payment_date date DEFAULT current_date,
  ADD COLUMN status text DEFAULT 'ACTIVE', ADD COLUMN method text, ADD COLUMN settlement_method text,
  ADD COLUMN reference text, ADD COLUMN comment text, ADD COLUMN payer_name text, ADD COLUMN created_at timestamptz,
  ADD COLUMN void_reason text, ADD COLUMN voided_at timestamptz, ADD COLUMN voided_by integer,
  ADD COLUMN transfer_id uuid, ADD COLUMN conversion_id uuid, ADD COLUMN operation_type text;
UPDATE public.payments SET cash_desk_id='00000000-0000-4000-8000-000000000030', amount_minor=5000 WHERE id=1;
ALTER TABLE public.expenses ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START 1000), ALTER COLUMN amount SET DEFAULT 0,
  ADD COLUMN deal_id integer CONSTRAINT expenses_deal_id_fkey REFERENCES public.deals(id),
  ADD COLUMN created_by_user_id integer REFERENCES public.users(id), ADD COLUMN cash_desk_id uuid REFERENCES public.dictionaries(id),
  ADD COLUMN amount_minor integer, ADD COLUMN amount_usd numeric, ADD COLUMN amount_tjs numeric, ADD COLUMN exchange_rate numeric,
  ADD COLUMN currency text DEFAULT 'USD', ADD COLUMN expense_date date, ADD COLUMN status text DEFAULT 'ACTIVE',
  ADD COLUMN method text, ADD COLUMN settlement_method text, ADD COLUMN reference text, ADD COLUMN recipient text,
  ADD COLUMN description text, ADD COLUMN category text, ADD COLUMN created_at timestamptz,
  ADD COLUMN void_reason text, ADD COLUMN voided_at timestamptz, ADD COLUMN voided_by integer,
  ADD COLUMN transfer_id uuid, ADD COLUMN conversion_id uuid, ADD COLUMN conversion_expense_id integer, ADD COLUMN operation_type text,
  ADD COLUMN idempotency_key varchar(128) UNIQUE;
GRANT USAGE ON SEQUENCE public.payments_id_seq,public.expenses_id_seq TO service_role;
CREATE TABLE public.barter_realization_results (status text);
GRANT SELECT ON public.barter_realization_results TO service_role;
