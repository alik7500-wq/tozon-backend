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
ALTER TABLE public.manual_notification_history
 ADD COLUMN IF NOT EXISTS sms_event_id bigint REFERENCES public.sms_events(id);

CREATE OR REPLACE FUNCTION public.guard_manual_notification_history()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  parent public.manual_notification_history%ROWTYPE;
  event_status text;
BEGIN
  IF NEW.status = 'MANUALLY_CONFIRMED' THEN
    SELECT * INTO parent FROM public.manual_notification_history WHERE id = NEW.parent_id;
    IF parent.status IS DISTINCT FROM 'LINK_REQUESTED'
      OR ROW(NEW.client_id, NEW.deal_id, NEW.project_id, NEW.created_by, NEW.channel,
             NEW.language, NEW.phone, NEW.message, NEW.sms_event_id)
         IS DISTINCT FROM
         ROW(parent.client_id, parent.deal_id, parent.project_id, parent.created_by, parent.channel,
             parent.language, parent.phone, parent.message, parent.sms_event_id) THEN
      RAISE EXCEPTION 'MANUAL_NOTIFICATION_PARENT_MISMATCH' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.sms_event_id IS NULL THEN RETURN NEW; END IF;

  SELECT status INTO event_status FROM public.sms_events
  WHERE id = NEW.sms_event_id AND client_id = NEW.client_id AND deal_id IS NOT DISTINCT FROM NEW.deal_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MANUAL_NOTIFICATION_EVENT_MISMATCH' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'MANUALLY_CONFIRMED' THEN
    IF event_status = 'PROCESSING' THEN
      RAISE EXCEPTION 'MANUAL_NOTIFICATION_SMS_PROCESSING' USING ERRCODE = '55000';
    END IF;
    UPDATE public.sms_events
       SET status = 'CANCELLED', cancelled_by = NEW.created_by, cancelled_at = now(),
           updated_at = now(), cancel_reason = 'MANUAL_MESSENGER_CONFIRMED'
     WHERE id = NEW.sms_event_id AND status = 'AWAITING_CONFIRMATION';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_manual_notification_history() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_manual_notification_history ON public.manual_notification_history;
CREATE TRIGGER guard_manual_notification_history BEFORE INSERT ON public.manual_notification_history
 FOR EACH ROW EXECUTE FUNCTION public.guard_manual_notification_history();

CREATE UNIQUE INDEX IF NOT EXISTS manual_notification_one_confirmation
 ON public.manual_notification_history(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS manual_notification_client_time
 ON public.manual_notification_history(client_id, created_at DESC);
ALTER TABLE public.manual_notification_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.manual_notification_history
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.manual_notification_history TO service_role;

REVOKE ALL ON SEQUENCE public.manual_notification_history_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.manual_notification_history_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.guard_manual_notification_history()
  FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
