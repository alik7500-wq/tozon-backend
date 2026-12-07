ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
CREATE TABLE public.projects (id bigint PRIMARY KEY);
CREATE TABLE public.leads (id bigint PRIMARY KEY, phone text, secondary_phone text, interested_project_id bigint);
CREATE TABLE public.users (id bigint PRIMARY KEY, name text, email text, role text, permissions text[], is_active bool, is_sales_rep bool, created_at timestamptz, updated_at timestamptz);
CREATE TABLE public.deals (id bigint PRIMARY KEY, lead_id bigint);
CREATE TABLE public.sms_events (id bigint PRIMARY KEY, client_id bigint, deal_id bigint, status text, cancelled_by bigint, cancelled_at timestamptz, updated_at timestamptz, cancel_reason text);
CREATE TABLE public.payments (id bigint PRIMARY KEY, amount numeric);
INSERT INTO public.payments VALUES (1,125.25);
INSERT INTO public.projects VALUES (7),(8);
INSERT INTO public.leads VALUES (4,'+12025550101',null,7),(9,'+12025550102',null,8);
INSERT INTO public.sms_events VALUES (21,4,null,'AWAITING_CONFIRMATION'),(22,4,null,'PROCESSING');
INSERT INTO public.users(id,role,permissions,is_active) VALUES
 (5,'SALES_MANAGER',ARRAY['sms.send','sms.project.7'],true),
 (6,'SALES_MANAGER',ARRAY['sms.send','sms.project.7'],true),
 (7,'SALES_MANAGER',ARRAY['sms.send','sms.project.8'],true),
 (8,'FINANCE_MANAGER',ARRAY['sms.history','sms.project.7'],true);
GRANT SELECT ON public.users TO anon;
GRANT SELECT ON public.leads TO service_role;
GRANT SELECT, UPDATE ON public.sms_events TO service_role;
