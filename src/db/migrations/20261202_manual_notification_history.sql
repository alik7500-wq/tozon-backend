BEGIN;
CREATE TABLE IF NOT EXISTS public.manual_notification_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operation_id uuid NOT NULL UNIQUE,
  project_id bigint REFERENCES public.projects(id),
  client_id bigint NOT NULL REFERENCES public.leads(id),
  deal_id bigint REFERENCES public.deals(id),
  created_by bigint NOT NULL REFERENCES public.users(id),
  channel text NOT NULL CHECK (channel IN ('WHATSAPP','TELEGRAM')),
  language text NOT NULL CHECK (language IN ('tj','ru')),
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  message text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 20000),
  status text NOT NULL CHECK (status IN ('LINK_REQUESTED','MANUALLY_CONFIRMED')),
  parent_id bigint REFERENCES public.manual_notification_history(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'LINK_REQUESTED' AND parent_id IS NULL) OR
         (status = 'MANUALLY_CONFIRMED' AND parent_id IS NOT NULL))
);
ALTER TABLE public.manual_notification_history ADD COLUMN IF NOT EXISTS project_id bigint REFERENCES public.projects(id);
CREATE UNIQUE INDEX IF NOT EXISTS manual_notification_one_confirmation
 ON public.manual_notification_history(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS manual_notification_client_time
 ON public.manual_notification_history(client_id, created_at DESC);
ALTER TABLE public.manual_notification_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_notification_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.manual_notification_history TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.manual_notification_history_id_seq TO service_role;
COMMIT;
